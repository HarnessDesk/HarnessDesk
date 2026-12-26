import type { FlowExecution } from '@harnessdesk/protocol'

import { sanitizeText } from './sanitize'

/**
 * Where a Run came from, as the run panel's provenance row says it: a trigger,
 * an MCP client by the name it stated (its version dropped, since the row
 * names who, not which build), a paired phone by the name it had when it
 * started the Run (with the Run ID the phone shows), a browser or an assistant connected
 * through the account by the name it paired with, or the person. Null when none of these is known.
 */
export const runOrigin = (run: Pick<FlowExecution, 'intake' | 'startedBy'> & { readonly id?: string }, goalOrigin: string | undefined): string | null => {
  if (run.intake) return `From trigger ${run.intake.trigger}`
  if (run.startedBy?.via === 'mcp') {
    const client = sanitizeText(run.startedBy.client).replace(/(?<=.)@[^@/]*$/, '').trim()
    return client ? `From an MCP client · ${client}` : 'From an MCP client'
  }
  if (run.startedBy?.via === 'phone') {
    // The Run ID is the one the phone shows for this start, so the two can be matched by eye.
    const phone = sanitizeText(run.startedBy.name ?? '').trim()
    return ['Started from a phone', ...(phone ? [phone] : []), ...(run.id ? [`Run ID ${run.id}`] : [])].join(' · ')
  }
  if (run.startedBy?.via === 'browser') {
    const browser = sanitizeText(run.startedBy.name ?? '').trim()
    return ['Started from a browser', ...(browser ? [browser] : [])].join(' · ')
  }
  if (run.startedBy?.via === 'assistant') {
    const assistant = sanitizeText(run.startedBy.name ?? '').trim()
    return ['Started by an assistant', ...(assistant ? [assistant] : [])].join(' · ')
  }
  return goalOrigin === 'person' ? 'Started by you' : null
}
