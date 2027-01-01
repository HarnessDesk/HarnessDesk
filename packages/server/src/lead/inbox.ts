import { isWaitingOnYou, LEAD_INBOX_LIMIT, leadDisplayName, leadNeedsYou, workWaitWords, type LeadDeskWaiting, type LeadDeskWaitingItem, type LeadInbox, type LeadInboxItem, type PendingConsentView, type LeadWindowProjection } from '@harnessdesk/protocol'

import { scrub } from '../phone-redact.js'
import type { PhoneDeskSummary } from '../phone-workspace.js'

/** One kept notice as the host stores it in preferences (`inbox`); read field by field, since a window writes it. */
const noticeOf = (raw: unknown): LeadInboxItem | null => {
  if (typeof raw !== 'object' || raw === null) return null
  const row = raw as Record<string, unknown>
  if (typeof row['id'] !== 'string' || !row['id'] || typeof row['title'] !== 'string' || typeof row['at'] !== 'number' || !Number.isFinite(row['at'])) return null
  const body = typeof row['body'] === 'string' ? scrub(row['body'], 300) : ''
  return { id: `notice:${row['id']}`, kind: 'notice', title: scrub(row['title'], 160) || 'Notice', ...(body ? { detail: body } : {}), at: row['at'], needsYou: false, read: row['read'] === true,
    ...(typeof row['open'] === 'string' ? { target: row['open'] } : {}) }
}

/**
 * The Lead's own lines: the question it asked that is still open, and, when it also waits on the person, that it does.
 * An ask leaves the Lead's stage as it was, so the question is listed by the desk's own record of it (`open`), never by
 * the stage: it stays while the person writes about something else, and goes once answered, expired or replaced.
 */
const leadItems = (window: LeadWindowProjection | null, now: number, waitSeenAt: number | undefined, ask: LeadInboxAsk | null | undefined, askSeenAt?: (id: string) => number | undefined): LeadInboxItem[] => {
  const asked: LeadInboxItem[] = ask ? [{ id: `ask:${ask.id}`, kind: 'ask', title: scrub(ask.question, 160) || 'A question for you', at: askSeenAt?.(ask.id) ?? now, needsYou: true, target: ask.id }] : []
  if (!window || window.stage === undefined || !isWaitingOnYou(window.stage)) return asked
  // One row for the Lead, counting each other thing it waits on; with the question's row they add up to `leadNeedsYou`,
  // the number the Lead's own word says.
  const needs = leadNeedsYou({ ...window, openAsk: !!ask }, true) - asked.length, count = needs > 1 ? { count: needs } : {}
  const name = leadDisplayName(window.settings?.name ?? 'dex')
  const requested = (window.personActions ?? []).flatMap(action => action.kind === 'worker-approval' && action.requestedAt !== undefined && action.requestedAt > 0 ? [action.requestedAt] : [])
  const recordedAt = requested.length ? Math.min(...requested) : window.failure?.at
  const at = waitSeenAt ?? (recordedAt && recordedAt > 0 ? recordedAt : now)
  return [...asked, { id: 'lead', kind: 'lead', title: `${name} is waiting for you`, ...(window.stageReason ? { detail: scrub(window.stageReason, 300) } : {}), at, needsYou: true, ...count }]
}
/** The Lead's open question as the desk's presence record holds it (`LeadPresenceStore.openAsk`, the ask states' `open`). */
export interface LeadInboxAsk { readonly id: string; readonly question: string }

/**
 * The inbox every surface lists. What needs the person comes from the same reads the desk's own screens use: the
 * Lead's window stage and the desk summary's needs-you work (host stages, never re-derived). The kept notices are the
 * desktop bell's own list. A notice that points at work already listed as needing the person is not listed twice.
 */
export const leadInbox = (input: {
  readonly consent?: readonly Pick<PendingConsentView, 'id' | 'sentence' | 'team' | 'createdAt'>[]
  readonly window: LeadWindowProjection | null
  readonly desk: PhoneDeskSummary | null
  readonly kept: unknown
  readonly now: number
  /** Start of the oldest open Lead wait, including the first sight of undated requests. */
  readonly waitSeenAt?: number
  /** When the desk first saw an ask, so the ask is dated by itself rather than by the read. */
  readonly askSeenAt?: (id: string) => number | undefined
  /** The Lead's question that is open now, or null when none is. */
  readonly ask?: LeadInboxAsk | null
}): LeadInbox => {
  const work: LeadInboxItem[] = (input.desk?.needsYou ?? []).filter(item => item.reason !== 'flow-consent').map(item => {
    // Why it waits, in words: a Team's own sentence, else the words for its stage reason. A reason is a host slug and is
    // never sent as text; one with no words is left unsaid, and the row falls back to its project.
    const detail = item.detail ? scrub(item.detail, 300) : workWaitWords(item.reason)
    return { id: `${item.kind}:${item.id}`, kind: item.kind, title: scrub(item.title ?? '', 160) || 'Untitled', ...(item.project ? { project: item.project } : {}),
      ...(detail ? { detail } : {}), at: input.desk?.inboxDates?.get(`${item.kind}:${item.id}`) ?? item.updatedAt, needsYou: true, target: item.id }
  })
  const lead = leadItems(input.window, input.now, input.waitSeenAt, input.ask, input.askSeenAt)
  const questions: LeadInboxItem[] = (input.consent ?? []).map(row => ({
    id: `consent:${row.id}`, kind: 'consent', title: scrub(row.sentence, 160) || 'Review a Flow step',
    at: row.createdAt, needsYou: true, target: row.id, ...(row.team ? { team: row.team } : {}),
  }))
  const waiting = [...lead, ...[...work, ...questions].sort((a, b) => b.at - a.at)].slice(0, LEAD_INBOX_LIMIT)
  // The keys a kept notice opens the same work by: `session:<runtime>:<session>` for a chat, `team:<id>` for a Team.
  const listed = new Set(work.flatMap(item => item.kind === 'chat' ? [`session:${item.target}`] : [`team:${item.target}`, `goal:${item.target}`]))
  const notices = (Array.isArray(input.kept) ? input.kept : []).map(noticeOf)
    .filter((one): one is LeadInboxItem => one !== null && !(one.target && listed.has(one.target)))
    .sort((a, b) => b.at - a.at).slice(0, LEAD_INBOX_LIMIT)
  const more = Math.max(0, (input.desk?.needsYouMore ?? 0) - (input.desk?.flowConsentMore ?? 0))
  return { version: 1, needsYou: lead.reduce((sum, item) => sum + (item.count ?? 1), 0) + work.length + questions.length + more, items: [...waiting, ...notices] }
}

/**
 * What waits on the person, as the Lead reads it beside the desk summary: the Inbox's own count and the rows it counts,
 * the open question among them, so a count the Lead says is the number the bell and the phone show and matches the
 * rows it lists (#2182). `more` is needs-you work past the list, counted but not listed.
 */
export const leadInboxWaiting = (inbox: LeadInbox): LeadDeskWaiting => {
  const items = inbox.items.flatMap((item): LeadDeskWaitingItem[] => !item.needsYou || item.kind === 'notice' ? []
    : [{ kind: item.kind, id: item.kind === 'lead' ? 'lead' : item.target ?? item.id, title: item.title,
      ...(item.project ? { project: item.project } : {}), ...(item.count ? { count: item.count } : {}) }])
  const listed = items.reduce((sum, item) => sum + (item.count ?? 1), 0)
  return { count: inbox.needsYou, items, more: Math.max(0, inbox.needsYou - listed) }
}
