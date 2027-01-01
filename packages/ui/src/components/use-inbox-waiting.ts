import { useEffect, useMemo, useSyncExternalStore } from 'react'
import { isLeadReasonSlug, runtimeId, sessionId, sessionKey, splitSessionKey, workWaitWords, type LeadInbox, type LeadInboxItem } from '@harnessdesk/protocol'
import type { InboxRunning, InboxWaiting } from '../design'
import { useSnapshot, useStore } from '../state/context'
import type { AppSnapshot, AppStore } from '../state/store'
import { sanitizeText } from '../lib/sanitize'
import { runsSaid } from '../lib/runs-unseen'
import { indexedSessionLabel, labelInWindow, sessionLabel } from '../lib/sessions'
import { backgroundFailureLabel } from '../lib/tasks'

type Opens = {
  readonly consent?: (id: string) => void
  readonly lead: () => void
  readonly team: (id: string) => void
  readonly chat: (runtime: string, session: string) => void
}

/**
 * The desk's needs-you rows as the bell lists them, drawn as plain text. The desk's titles go to a phone and a browser
 * too, with anything that looks like a path taken out; `nameOf` is what this window itself calls a chat.
 */
export const inboxWaiting = (inbox: LeadInbox | null, open: Opens, nameOf?: (runtime: string, session: string) => string | undefined): readonly InboxWaiting[] =>
  (inbox?.items ?? []).filter(item => item.needsYou).map((item: LeadInboxItem) => {
    const target = item.target ?? ''
    const at = target.indexOf(':')
    const onOpen = item.kind === 'lead' || item.kind === 'ask' ? open.lead
      : item.kind === 'consent' && target && open.consent ? () => open.consent?.(target)
      : item.kind === 'team' ? () => open.team(target)
      : item.kind === 'chat' && at > 0 ? () => open.chat(target.slice(0, at), target.slice(at + 1))
      : undefined
    const title = (item.kind === 'chat' && at > 0 && nameOf?.(target.slice(0, at), target.slice(at + 1))) || item.title
    const place = item.project ? sanitizeText(item.project) : undefined
    // The host says why a chat or a Team waits in words. An older host sent a chat's stage reason instead: that is
    // read through the same words, and a reason with none says nothing.
    const detail = (item.kind === 'chat' || item.kind === 'team') && item.detail
      ? workWaitWords(item.detail) ?? (isLeadReasonSlug(item.detail) ? undefined : sanitizeText(item.detail)) : undefined
    return { id: item.id, title: sanitizeText(title), ...(place ? { place } : {}), ...(detail ? { detail } : {}), ...(onOpen ? { onOpen } : {}) }
  })

export const backgroundFailures = (snapshot: Pick<AppSnapshot, 'tasks' | 'sessions' | 'history' | 'historyIdentity'>, open: Opens['chat']): readonly InboxWaiting[] => {
  return [...snapshot.tasks].flatMap(([key, tasks]) => {
    const live = snapshot.sessions.get(key)
    const detail = backgroundFailureLabel(tasks, live?.turns)
    if (!detail) return []
    const { runtime, id } = splitSessionKey(key)
    const matches = (row: { runtime: string; id: string }) => row.runtime === runtime && row.id === id
    const row = snapshot.history.find(matches) ?? snapshot.historyIdentity.find(matches) ?? live
    if (!row || row.archived) return []
    return [{ id: key, title: sanitizeText(indexedSessionLabel(row, live, 'Untitled conversation')), detail, onOpen: () => open(runtime, id) }]
  })
}

/** How long a burst of desk changes is let settle before the inbox is read again, and the slowest it is read. */
const SETTLE_MS = 400
const EVERY_MS = 30_000

/** One read of the desk's inbox per store, shared by every surface that shows it, so the bell and the Lead's word read
 * the same answer at the same moment. */
interface Shared { generation: number; inbox: LeadInbox | null; readonly listeners: Set<() => void>; users: number; soon?: ReturnType<typeof setTimeout>; every?: ReturnType<typeof setInterval> }
const shared = new WeakMap<object, Shared>()
const entry = (store: AppStore): Shared => {
  let found = shared.get(store)
  if (!found) shared.set(store, found = { generation: 0, inbox: null, listeners: new Set(), users: 0 })
  return found
}
const read = (store: AppStore, one: Shared) => {
  // A store without a transport (a window still connecting, a test's partial store) reads nothing.
  const transport = store.transport
  if (!one.users || typeof transport?.request !== 'function') return
  const mine = ++one.generation
  void Promise.resolve().then(() => transport.request('lead/inbox/read', {})).then(next => {
    if (!one.users || mine !== one.generation) return
    one.inbox = next
    for (const listener of one.listeners) listener()
  }).catch(() => {})
}
const noLead = () => () => {}

/**
 * What waits on the person, read from the desk (`lead/inbox/read`): the same inbox the phone lists. Read again when the
 * Lead, a Team or a conversation changes, and every half minute besides; a desk that cannot answer leaves the last
 * answer in place. Null until the desk has answered.
 */
export const useLeadInbox = (): LeadInbox | null => {
  const store = useStore(), snapshot = useSnapshot(), one = entry(store)
  const lead = useSyncExternalStore(store.lead?.subscribe ?? noLead, () => store.lead?.state)
  const inbox = useSyncExternalStore(listener => { one.listeners.add(listener); return () => { one.listeners.delete(listener) } }, () => one.inbox)
  useEffect(() => {
    one.users++
    if (one.users === 1) one.every = setInterval(() => read(store, one), EVERY_MS)
    return () => {
      one.users--
      if (!one.users) { one.generation++; clearInterval(one.every); clearTimeout(one.soon) }
    }
  }, [store, one])
  // A paused queue and a failed turn are in the inbox too. Every line an agent
  // writes changes the sessions, so they are told apart by which ones failed.
  const failed = useMemo(() => [...snapshot.sessions ?? []].flatMap(([key, session]) => session.turns?.at(-1)?.status === 'failed' ? [key] : []).join('\n'), [snapshot.sessions])
  // An approval can leave while its conversation keeps running. The resolution
  // event changes the approval list even if the optimistic answer removed the card.
  const changed = [lead?.revision, lead?.stage, lead?.personActions?.length, lead?.away?.asks, snapshot.goals, snapshot.teams, snapshot.sessions?.size, snapshot.queues, snapshot.merges, failed, snapshot.approvals, snapshot.inbox, snapshot.pendingConsent] as const
  useEffect(() => {
    clearTimeout(one.soon)
    one.soon = setTimeout(() => read(store, one), SETTLE_MS)
  }, [store, one, ...changed]) // eslint-disable-line react-hooks/exhaustive-deps
  return inbox
}

/** The bell's needs-you rows, including any first messages that wait on this desk. */
export const useInboxWaiting = (consent?: (id: string) => void, reviewStart?: (id: string) => void): { readonly rows: readonly InboxWaiting[]; readonly needs: number; readonly failures: readonly InboxWaiting[]; readonly running: readonly InboxRunning[] } => {
  const store = useStore(), inbox = useLeadInbox()
  const { tasks, sessions, history, historyIdentity, conversationLineages, failedStarts, pendingFailedStarts, archivedRunning } = useSnapshot()
  const failures = useMemo(() => backgroundFailures({ tasks, sessions, history, historyIdentity }, (runtime, session) => {
    void store.openSession(sessionId(session), { runtime: runtimeId(runtime) }).then(() => {
      if (store.getSnapshot().activeSessionKey === sessionKey(runtime, session)) store.openDetailsTab('tasks')
    })
  }), [tasks, sessions, history, historyIdentity, store])
  const running = useMemo(() => (archivedRunning ?? []).map(row => ({ id: `${row.runtime}:${row.sessionId}`, title: sessionLabel({ title: row.title }),
    state: runsSaid(row.runs), ...(row.detail ? { detail: row.detail } : {}), stopping: row.stopping === true,
    onOpen: () => void store.openSession(row.sessionId, { runtime: row.runtime }), onStop: () => void store.stopArchived(row) })), [archivedRunning, store])
  return useMemo(() => {
    const starts = reviewStart ? failedStarts.map(start => ({
      id: `failed-start:${start.id}`,
      title: start.text.trim().split('\n')[0] || 'Message with attachments',
      detail: pendingFailedStarts.get(start.id) === 'window' ? 'Kept only in this window'
        : pendingFailedStarts.has(start.id) ? 'Waiting to save on the desk'
        : start.session && start.delivery !== 'ready' ? 'Send could not be confirmed'
        : start.session ? 'Message could not be sent' : 'Session could not start',
      onOpen: () => reviewStart(start.id),
    })) : []
    const waiting = inboxWaiting(inbox, {
      consent,
      lead: () => store.openDestination({ kind: 'lead' }),
      // A Team waiting on a decision opens that decision, not only the Team (sam-45).
      team: id => { void store.openTeamWaiting(id) },
      chat: (runtime, session) => { void store.openSession(sessionId(session), { runtime: runtimeId(runtime) }) },
    }, (runtime, session) => labelInWindow({ history, historyIdentity, sessions, conversationLineages }, runtime, session))
    return { rows: [...starts, ...waiting], needs: (inbox?.needsYou ?? 0) + starts.length, failures, running }
  }, [inbox, store, failures, running, consent, failedStarts, pendingFailedStarts, reviewStart, history, historyIdentity, sessions, conversationLineages])
}
