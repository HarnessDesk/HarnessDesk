import type { FlowExecutionEnd } from '@harnessdesk/protocol'

/** Who ended a Run that was stopped. `name` is as it was stated, so a surface cleans it before it shows it. */
export interface RunStopper {
  readonly who: 'person' | 'assistant' | 'lead' | 'desk'
  /** What an assistant calls itself, without its version; null for everyone else and when it gave none. */
  readonly name: string | null
  /** Where the person was, when it was not the window. */
  readonly from: 'phone' | 'cli' | null
}

/** Null when the Run was not stopped, or did not record how it ended. */
export const runStopper = (end: FlowExecutionEnd | null | undefined): RunStopper | null => {
  if (end?.kind !== 'stopped') return null
  if (end.by === 'desk') return { who: 'desk', name: null, from: null }
  const via = end.via
  switch (via?.via) {
    case 'mcp': return { who: 'assistant', name: via.client.replace(/(?<=.)@[^@/]*$/, '').trim() || null, from: null }
    case 'lead': return { who: 'lead', name: null, from: null }
    default: return { who: 'person', name: null, from: via?.via ?? null }
  }
}

const WHO = { person: 'you', assistant: 'an assistant', lead: 'the Lead', desk: 'the desk' } as const

/** "Stopped by an assistant": an ending's title, the same on every surface. */
export const stoppedTitle = (stopper: RunStopper): string => `Stopped by ${WHO[stopper.who]}`

const withFacts = (said: string, stopper: RunStopper): string => [said, stopper.name,
  stopper.from === 'cli' ? 'From the command line' : stopper.from === 'phone' ? 'From a phone' : null].filter(Boolean).join(' · ')

/** "By an assistant · Builder", "By you · From the command line": the line that says who, beside an ending's own words. */
export const stoppedLine = (stopper: RunStopper): string => withFacts(`By ${WHO[stopper.who]}`, stopper)

/** The sentences a Stop records when nobody wrote a reason: they say it was stopped, and by whom, and nothing else. */
const ONLY_STOPPED = /^(?:you|the person|an assistant|the lead|the desk) stopped this (?:run|flow)\.?(?: no further step starts\.?)?(?: its cards and findings are kept\.?)?$/i

/** The reason somebody gave for a stop; null when it says no more than who stopped it. */
export const ownStopReason = (reason: string | null | undefined): string | null =>
  reason && !ONLY_STOPPED.test(reason.trim()) ? reason : null

/** A stop said once: the reason that was given, then who. With no reason of its own, who stopped it is the whole
 * sentence, "Stopped by you", because "By you" alone does not say what was done. */
export const stoppedWords = (stopper: RunStopper, reason: string | null | undefined): string => {
  const own = ownStopReason(reason)
  return own ? `${own} · ${stoppedLine(stopper)}` : withFacts(stoppedTitle(stopper), stopper)
}
