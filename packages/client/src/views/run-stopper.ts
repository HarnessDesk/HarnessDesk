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

/** "By an assistant · Builder", "By you · From the command line": the line that says who, beside an ending's own words. */
export const stoppedLine = (stopper: RunStopper): string => [`By ${WHO[stopper.who]}`, stopper.name,
  stopper.from === 'cli' ? 'From the command line' : stopper.from === 'phone' ? 'From a phone' : null].filter(Boolean).join(' · ')
