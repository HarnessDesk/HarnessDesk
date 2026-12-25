/** The words the desk itself writes to the Lead when a saved task's time comes, and how a surface shows them short. */
export const LEAD_SCHEDULED = 'Scheduled: '
/** Opens the request for a new plan when a repeating task can no longer run as approved. The rest of it names its limits. */
export const LEAD_REPEAT_REDRAFT = 'Draft a fresh reviewed plan for this recurring task.'

const TITLE = 120

/**
 * A thread's messages from the desk's timetable as one short line each, naming the task and nothing else of it: the
 * full text is for the Lead, and carries the limits of a run. They are known by their `source`; one stored before
 * messages had one is known by the desk's own words. Answers the line for a message, or null for any other.
 */
export const scheduledLines = (): (message: { readonly role?: unknown; readonly text?: unknown; readonly source?: unknown }) => string | null => {
  let title = ''
  return ({ role, text, source }) => {
    if (role !== 'user' || typeof text !== 'string') return null
    const first = text.split('\n', 1)[0]!
    const opens = first.startsWith(LEAD_SCHEDULED)
    if (source !== 'schedule' && (source !== undefined || !(opens || first.startsWith(LEAD_REPEAT_REDRAFT)))) return null
    if (opens) title = first.slice(LEAD_SCHEDULED.length).trim()
    // The request for a new plan names no task; it follows the message that did.
    const named = opens || first.startsWith(LEAD_REPEAT_REDRAFT) ? title : ''
    return named ? `${LEAD_SCHEDULED}${named.length > TITLE ? `${named.slice(0, TITLE - 1).trimEnd()}…` : named}` : 'Scheduled run'
  }
}
