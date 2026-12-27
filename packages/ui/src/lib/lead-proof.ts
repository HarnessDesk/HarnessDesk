import { leadProofCount, leadProofState, leadProofWords, leadWorkNamedIn, leadWorkShown, type LeadMessageRef, type LeadProofLine, type LeadProofState, type LeadWorkBoard, type LeadWorkCard, type LeadWorkGroup } from '@harnessdesk/protocol'
import type { LeadProofLook, LeadWorkLook } from '../design'
export { leadProofWords, leadWorkShown }

export interface LeadProofReading {
  readonly look: LeadProofLook
  /** The few words at the end of the row. */
  readonly label: string
  /** Neither the desk's finding nor the person's word settles it: the row offers how. Another agent's yes does not either. */
  readonly open: boolean
  /** What was found, where the label cannot say it: a reason, or the files that also changed. Untrusted prose. */
  readonly detail?: string
}

const LOOK: Readonly<Record<LeadProofState, LeadProofLook>> = {
  shown: 'shown', failed: 'failed', opinion: 'opinion', against: 'against', person: 'person', waived: 'waived', old: 'missing', missing: 'missing',
}

/** One line as the person reads it: what shows it is done, or that nothing does. */
export const leadProofReading = (line: LeadProofLine, version: string | null): LeadProofReading => {
  if (line.running) return { look: 'running', label: 'Checking…', open: false }
  const state = leadProofState(line, version), mark = line.mark, look = LOOK[state]
  if (state === 'missing' || !mark) return { look, label: 'Not shown', open: true, ...(line.why ? { detail: line.why } : {}) }
  // A try since then that showed nothing leaves the mark, and says why beside it.
  const said = (what?: string) => { const detail = [what, line.why && `Tried again: ${line.why}`].filter(Boolean).join(' · '); return detail ? { detail } : {} }
  // What was true of an earlier version says nothing of this one, whoever said it.
  if (state === 'old') return { look, label: 'Changed since it was checked', open: true, ...said() }
  // A one-word check ("test") starts the words; a command keeps its own spelling.
  if (mark.kind === 'check') return { look, label: `${/^[a-z]+$/.test(mark.name) ? mark.name[0]!.toUpperCase() + mark.name.slice(1) : mark.name} ${mark.passed ? 'passed' : 'failed'}`, open: !mark.passed, ...said() }
  if (mark.kind === 'files') return mark.passed ? { look, label: 'Files checked', open: false, ...said() }
    : { look, label: 'Other files changed', open: true, ...said(mark.others.join(', ')) }
  if (mark.kind === 'opinion') return { look, label: `${mark.agent}: ${mark.yes ? 'yes' : 'no'}`, open: true, ...said(mark.said) }
  return mark.kind === 'person' ? { look, label: 'You checked it', open: false } : { look, label: 'Not needed', open: false }
}

/** Whether everything asked for is shown, or the person said it is not needed: only then does finished work earn a tick. */
export const leadWorkAllShown = (card: Pick<LeadWorkCard, 'proof'>): boolean => {
  if (!card.proof) return false
  const { shown, of } = leadProofCount(card.proof.lines, card.proof.version)
  return shown === of
}

/** Where work of a group stands, for its mark; null where there is nothing to say. Stopped and dropped work says so in words. */
export const leadWorkLook = (group: LeadWorkGroup, card?: LeadWorkCard): LeadWorkLook | null => group === 'needs-you' ? 'needs-you'
  : group === 'working' ? card && card.stage !== 'working' ? null : 'working'
  : group === 'done' ? card?.outcome === 'dropped' || card?.stage === 'stopped' ? null : card && leadWorkShown(card) && !leadWorkAllShown(card) ? 'finished' : 'done'
  : card && leadWorkShown(card) ? 'to-check' : null

/** The board in the order the person asked for things. */
const inOrder = (work: LeadWorkBoard | null | undefined): readonly LeadWorkCard[] => [...work?.items ?? []].sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id, undefined, { numeric: true }))

interface Reply { readonly id: string; readonly role: string; readonly text: string; readonly refs?: readonly LeadMessageRef[]; /** When the desk wrote it; absent on an old one. */ readonly at?: number }
/** Whether a reply speaks of this work: it names the item or its chat, or, with no such link, says its title. */
const speaksOf = (reply: Reply, card: LeadWorkCard): boolean => reply.refs?.length
  ? reply.refs.some(ref => ref.kind === 'work' ? ref.id === card.id : (ref.kind === 'chat' || ref.kind === 'session') && card.links.chats.includes(ref.id))
  : leadWorkNamedIn(reply.text, [{ kind: 'session', id: card.id, title: card.title }]).length > 0
/**
 * Where finished work is shown: under the last reply that speaks of it, so it is read once and beside what
 * was said of it. Work no reply names stands at the end while it is open. Once it closes it stays under the last reply
 * written by then: "Both jobs are finished" names neither, and is the answer that relies on them (#2968). Closed work
 * from before the replies shown here is in the list of work only.
 */
export const leadProofPlaces = (work: LeadWorkBoard | null | undefined, messages: readonly Reply[]): { readonly under: ReadonlyMap<string, readonly LeadWorkCard[]>; readonly end: readonly LeadWorkCard[] } => {
  const under = new Map<string, LeadWorkCard[]>(), end: LeadWorkCard[] = []
  for (const card of inOrder(work)) {
    if (card.stage === 'working' || card.stage === 'queued' || card.stage === 'blocked' || card.stage === 'stopped' || card.outcome === 'dropped') continue
    // Work with no lines gets a card too when a chat finished it: that nobody checked it is said beside what was said of
    // it, with the way to have it looked at, also once the Lead's reply has settled it.
    if (!card.proof && leadWorkShown(card) === null) continue
    const { closedAt } = card, replies = messages.filter(message => message.role === 'assistant').reverse()
    const reply = replies.find(message => speaksOf(message, card)) ??
      (closedAt === undefined ? undefined : replies.find(message => message.at !== undefined && message.at <= closedAt))
    if (reply) under.set(reply.id, [...under.get(reply.id) ?? [], card])
    else if (closedAt === undefined) end.push(card)
  }
  return { under, end }
}

/**
 * The jobs each reply handed out: work with a chat, under the first reply that names it by a link, so the list stays
 * where the person read of it and follows what becomes of it. Work whose finished card stands under that same reply is
 * left to the card.
 */
export const leadJobPlaces = (work: LeadWorkBoard | null | undefined, messages: readonly Reply[], shown: ReadonlyMap<string, readonly LeadWorkCard[]>): ReadonlyMap<string, readonly LeadWorkCard[]> => {
  const under = new Map<string, LeadWorkCard[]>()
  for (const card of inOrder(work)) {
    if (!card.links.chats.length) continue
    const reply = messages.find(message => message.role === 'assistant' && !!message.refs?.length && speaksOf(message, card))
    if (reply && !shown.get(reply.id)?.includes(card)) under.set(reply.id, [...under.get(reply.id) ?? [], card])
  }
  return under
}
