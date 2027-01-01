import { isBusy, sessionKey, type ConversationLineage, type Session, type SessionKey, type SessionSummary } from '@harnessdesk/protocol'
import { seatLabelsOf } from '../lib/seat-names'
import { isRecordConversation } from '../lib/team-record'
import type { Destination, DestinationHistory } from './destinations'
import type { AppSnapshot } from './snapshot'
import type { Workbench } from './workbench'

export const segmentKey = (segment: ConversationLineage['segments'][number]): SessionKey =>
  sessionKey(segment.runtime, segment.sessionId)

export const activeSegmentKey = (lineages: AppSnapshot['conversationLineages'], key: SessionKey): SessionKey => {
  const segment = lineages.get(key)?.segments.at(-1)
  return segment ? segmentKey(segment) : key
}

/** The key a conversation's sidebar row goes by: its first segment's, whichever agent holds it now. */
export const rowSegmentKey = (lineages: AppSnapshot['conversationLineages'], key: SessionKey): SessionKey => {
  const segment = lineages.get(key)?.segments[0]
  return segment ? segmentKey(segment) : key
}

/**
 * Whether the newest segment has finished a turn of its own. Right after a switch of agent it has not, while the row
 * still shows the first segment's times (`conversationRows`): there is nothing yet to mark as new. A conversation that
 * never changed agents has one segment, and its row's own times already say so.
 */
export const newestSegmentFinished = (snapshot: Pick<AppSnapshot, 'conversationLineages' | 'history' | 'historyIdentity'>, key: SessionKey): boolean => {
  if (!snapshot.conversationLineages.has(key)) return true
  const newest = activeSegmentKey(snapshot.conversationLineages, key)
  const is = (row: SessionSummary) => sessionKey(row.runtime, row.id) === newest
  return (snapshot.history.find(is) ?? snapshot.historyIdentity.find(is))?.lastCompletedAt !== undefined
}

/**
 * Whether the conversation holds a folder besides its working folder that a caller asked for. The host is the one that
 * says which of them it gave the conversation itself (`projectRoots`, for the repositories linked into its project), and
 * those do not stop a switch; any other, and every folder when the host has not said, does.
 */
const holdsRequestedRoots = (session: Session): boolean => {
  const given = session.settings?.projectRoots
  return Boolean(session.settings?.workspaceRoots?.some(path => path !== session.cwd && !given?.includes(path)))
}

export const canSwitchConversation = (snapshot: AppSnapshot, session: Session): boolean => {
  const key = sessionKey(session.runtime, session.id)
  // A failed turn leaves the status at `error`, and that is exactly when a
  // person wants another agent: nothing is running and the history is whole.
  const resting = session.status.type === 'error' || session.status.type === 'idle' && !session.status.subagentsRunning
  return resting && !isBusy(session) &&
    !session.testCommit && !session.archived && !session.deskCopy && !session.historyPending && session.itemsLoaded &&
    !session.settings?.agent && !session.settings?.ceiling && !holdsRequestedRoots(session) &&
    (!session.goal || session.goal.status === 'complete') &&
    !snapshot.switchingConversations.has(key) && !snapshot.loadingSessions.has(key) &&
    activeSegmentKey(snapshot.conversationLineages, key) === key &&
    !snapshot.queues.get(key)?.messages.length && !snapshot.approvals.some(approval => approval.key === key) &&
    !snapshot.tasks.get(key)?.some(task => task.state === 'running') &&
    ![...snapshot.carryOnIncidents.values()].some(incident => incident.runtime === session.runtime && incident.sessionId === session.id &&
      ['deciding', 'asked', 'waiting-reset', 'sending'].includes(incident.state)) &&
    !snapshot.worktrees.some(tree => tree.managed && (session.cwd === tree.path || session.cwd.startsWith(`${tree.path.replace(/\/$/, '')}/`))) &&
    !seatLabelsOf(snapshot).has(key) && !isRecordConversation(snapshot.goals.values(), key)
}

/** Only the pane handle changes. Back, Forward and review returns keep their positions. */
export const conversationHistory = (history: DestinationHistory, lineages: AppSnapshot['conversationLineages']): DestinationHistory => {
  const resolve = (entry: Destination): Destination => {
    if (entry.kind === 'changes-review' && entry.member) {
      const member = activeSegmentKey(lineages, entry.member)
      return member === entry.member ? entry : { ...entry, member }
    }
    const view = entry.kind === 'work' ? entry.view : entry.kind === 'changes-review' ? entry.returnTo : null
    if (view?.kind !== 'conversation' || !view.session) return entry
    const key = activeSegmentKey(lineages, view.session)
    if (key === view.session) return entry
    const next = { ...view, session: key }
    if (entry.kind === 'work') return { ...entry, view: next }
    if (entry.kind === 'changes-review') return { ...entry, returnTo: next }
    return entry
  }
  const current = resolve(history.current), back = history.back.map(resolve), forward = history.forward.map(resolve)
  return current === history.current && back.every((one, i) => one === history.back[i]) && forward.every((one, i) => one === history.forward[i])
    ? history : { current, back, forward }
}

/** Panels follow the chat. Their mounted resources, including browser partitions, keep their own identity. */
export const conversationPanels = (workbench: Workbench, lineages: AppSnapshot['conversationLineages']): Workbench => {
  const frameTools = { ...workbench.frameTools }
  const frameSubjects = { ...workbench.frameSubjects }
  const owners = new Map<string, string>()
  for (const [key] of lineages) {
    const subject = `session:${key}`
    const intent = workbench.frameTools[subject], scope = workbench.frameSubjects[subject]
    if (!intent && !scope) continue
    const active = activeSegmentKey(lineages, key)
    if (active === key) continue
    const target = `session:${active}`
    owners.set(subject, target)
    if (intent) frameTools[target] = intent
    if (scope) frameSubjects[target] = { ...scope, view: { kind: 'conversation', session: active } }
    delete frameTools[subject]
    delete frameSubjects[subject]
  }
  if (owners.size === 0) return workbench
  const toolOwners = Object.fromEntries(Object.entries(workbench.toolOwners).map(([id, owner]) => [id, owners.get(owner) ?? owner]))
  return { ...workbench, frameTools, frameSubjects, toolOwners }
}

/** A page can contain only the newest segment. Each lineage still gets the original row identity. */
export const conversationRows = (
  rows: readonly SessionSummary[], identity: readonly SessionSummary[], lineages: AppSnapshot['conversationLineages'],
): readonly SessionSummary[] => {
  if (!lineages.size) return rows
  const byKey = new Map([...identity, ...rows].map(row => [sessionKey(row.runtime, row.id), row]))
  const seen = new Set<string>()
  return rows.flatMap(row => {
    const lineage = lineages.get(sessionKey(row.runtime, row.id))
    const first = lineage?.segments[0], last = lineage?.segments.at(-1)
    if (!lineage || !first || !last) return [row]
    if (seen.has(lineage.conversationId)) return []
    seen.add(lineage.conversationId)
    const root = byKey.get(segmentKey(first)) ?? row
    const latest = byKey.get(segmentKey(last))
    const active = latest ?? row
    return [{ ...root, id: first.sessionId, runtime: first.runtime, conversation: lineage,
      updatedAt: Math.max(root.updatedAt, active.updatedAt), status: active.status, quietSince: latest?.quietSince,
      lastCompletedAt: active.lastCompletedAt ?? root.lastCompletedAt, lastOpenedAt: active.lastOpenedAt ?? root.lastOpenedAt }]
  })
}
