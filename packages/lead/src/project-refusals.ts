/**
 * Why the desk does not take a call to the project it is about.
 *
 * The host finds the project before any permission is decided, so each of these refuses that one call and nothing else:
 * no rule was read as a yes, nothing was looked at and nothing started. None of them is a reason to end the Lead. The
 * host names the code; the words are the model's to read and pass on, and hold no path and no text of the project.
 */
export const LEAD_PROJECT_REFUSALS = Object.freeze({
  // The name is not echoed: it may be anything.
  'lead-project-unknown': 'Tool failed: no open project on this desk has that name. Nothing was started. Call desk_summary and use a name from open; if none fits, ask the person which project they mean, or to open it on the desk first.',
  'lead-project-unresolved': 'Tool failed: the desk could not tell which project this is about. Nothing was read or started. Use a name from open in desk_summary; if that fails too, tell the person.',
  'lead-project-gone': 'Tool refused: that project\'s folder is not on this computer any more. Nothing was read or started there. Tell the person; do not try again. Other projects answer as before.',
  'lead-project-silent': 'Tool failed: that project\'s folder did not answer in time. Its disk may be slow or not connected; do not say it is gone. Nothing was read or started there. Tell the person; try again when they ask.',
  'lead-project-not-open': 'Tool refused: that project is not open on this computer now: it was closed, or its folder was replaced by another one. Nothing was read or started there. Only the person can open it, on the computer. Tell them once; do not try again.',
  'lead-project-rules': 'Tool refused: that project\'s rules for you (.harnessdesk/lead.json) cannot be read, are not valid, or allow more than this desk does. Nothing is read or started there until the person puts the file right. Tell them; do not try again.',
  // The Lead's own project. Its rules are read before every call, so while they fail no call is taken, in any project.
  'lead-own-rules': 'Tool refused: your own project\'s rules (.harnessdesk/lead.json) cannot be read, are not valid, or allow more than this desk does. Nothing is read or started in any project until the person puts it right. Tell them; do not try again.',
  'lead-own-silent': 'Tool failed: your own project\'s folder did not answer in time, so nothing was read or started in any project. Its disk may be slow or not connected; do not say it is gone. Tell the person; try again when they ask.',
  'lead-project-closed': 'Tool refused: your project folder is not open on this computer now. Only the person can open it again, and nothing goes on until they have.',
})
export type LeadProjectRefusal = keyof typeof LEAD_PROJECT_REFUSALS
export const isLeadProjectRefusal = (code: unknown): code is LeadProjectRefusal => typeof code === 'string' && Object.hasOwn(LEAD_PROJECT_REFUSALS, code)

export class LeadProjectRefusedError extends Error {
  constructor(readonly wireCode: LeadProjectRefusal) { super(wireCode) }
}
/** The refusals that are news about one listed project, and leave the others as they were. */
const ABOUT_ONE: readonly LeadProjectRefusal[] = ['lead-project-gone', 'lead-project-silent', 'lead-project-not-open', 'lead-project-rules']
/** Which project a refused call was about, and why it was refused: the same words for the same answer. Null for any other. */
export const leadProjectRefusalAbout = (code: LeadProjectRefusal, input: unknown): string | null => {
  const { project, id, moveFrom } = (input ?? {}) as Record<string, unknown>
  const named = [moveFrom, id, project].find(one => typeof one === 'string')
  return ABOUT_ONE.includes(code) && typeof named === 'string' ? `${code} ${named.trim().toLowerCase().replace(/\s+/g, ' ')}` : null
}
/** The words for a refused call. A chat the Lead cannot stop from here goes on, so there the person is told where they can. */
export const leadProjectRefusalText = (code: LeadProjectRefusal, tool: string): string =>
  LEAD_PROJECT_REFUSALS[code] + (tool === 'chat_stop' && ABOUT_ONE.includes(code) ? ' The chat may still be running: the person can stop it in the chat itself.' : '')
/** The refusal an error carries, on either side of the child's pipe. Null for any other failure. */
export const leadProjectRefusalOf = (error: unknown): LeadProjectRefusal | null => {
  const code = (error as { wireCode?: unknown } | null | undefined)?.wireCode
  return isLeadProjectRefusal(code) ? code : null
}
