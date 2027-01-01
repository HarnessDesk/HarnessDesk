import { useEffect, useState } from 'react'

import { seatRunsWords, seatWorkedMs, type CeilingLevel, type SeatRecord } from '@harnessdesk/protocol'

import { KeyValue, KeyValueRow, SummaryList, SummaryItem, ToolSection, ToolFold, ToolProse, Chip, InlineParts } from '../design'
import { ceilingWords, originWords, passedReason, seatCeilingWords } from '../lib/agents'
import { ceilingTitle } from '../lib/ceilings'
import { shortSha } from '../lib/evidence'
import { shortPath } from '../lib/paths'
import { folderName } from '../lib/projects'
import { namedById, usePlaceName } from '../lib/session-branches'
import { formatDuration } from '../lib/duration'
import { sanitizeText } from '../lib/sanitize'
import { fullWhen, shortWhen } from '../lib/when'
import { useActiveSession, useSnapshot, useStore } from '../state/context'
import { SeatAttachments } from './SeatAttachments'

/**
 * `besideConversation`: drawn under the Conversation card, which already says
 * the Agent and its ceiling — so this card's summary keeps only what is its
 * own (what the seat runs on, its role), and says neither again.
 */
export const SeatRecordBlock = ({ besideConversation = false }: { readonly besideConversation?: boolean } = {}) => {
  const store = useStore()
  const session = useActiveSession()
  const runtime = session?.runtime ?? null
  const id = session?.id ?? null
  const key = JSON.stringify([runtime, id])
  // Its model and time are read from its turns, so the record is read again as one begins or ends.
  const last = session?.turns.at(-1)
  const turn = last ? `${last.id}:${last.status}` : ''
  const [read, setRead] = useState<
    | { readonly key: string; readonly seat: SeatRecord | null }
    | { readonly key: string; readonly problem: string }
    | null
  >(null)

  useEffect(() => {
    if (!runtime || !id) return
    let live = true
    const asked = JSON.stringify([runtime, id])
    store.seatRecord(runtime, id).then(
      (seat) => {
        if (live) setRead({ key: asked, seat })
      },
      (error: unknown) => {
        if (live) setRead({ key: asked, problem: error instanceof Error ? error.message : String(error) })
      },
    )
    return () => {
      live = false
    }
  }, [store, runtime, id, turn])

  if (!read || read.key !== key) return null
  if ('problem' in read) {
    return <ToolSection label="Seat record" fold value="Read failed"><ToolProse>{`Its Seat record could not be read: ${read.problem}`}</ToolProse></ToolSection>
  }
  return read.seat ? <SeatRecordView seat={read.seat} besideConversation={besideConversation} /> : null
}

const closedWords = (why: string): string =>
  why === 'deleted' ? 'Its conversation was deleted' : `Closed — ${why}`

const LEVEL_WORDS: Readonly<Record<CeilingLevel, string>> = {
  read: 'Read',
  edit: 'Edit',
  publish: 'Publish',
  merge: 'Merge',
}

export const orderWords = (standing: SeatRecord['standing']): string =>
  standing.kind === 'permission'
    ? ceilingWords(standing.permission)
    : standing.kind === 'ceiling'
      ? `${LEVEL_WORDS[standing.level]} · its ceiling`
      : 'Unknown · its ceiling was not kept'

export const SeatRecordView = ({ seat, presentation = 'rail', besideConversation = false }: { readonly seat: SeatRecord; readonly presentation?: 'rail' | 'content'; readonly besideConversation?: boolean }) => {
  const snapshot = useSnapshot()
  const placeName = usePlaceName()
  const now = Date.now()
  /* A moment is said short, with the whole date and time as its title. */
  const when = (at: number) => <span title={fullWhen(at)}>{shortWhen(at, now)}</span>
  const project = seat.checkout.project.split('/').filter(Boolean).at(-1) ?? null
  const room = seat.board ? (snapshot.teams.get(seat.board)?.name ?? 'a room this desk no longer has') : null
  // What its turns ran on, as the desk kept them; where it kept none, what it was seated on, said as that.
  const ran = Boolean(seat.ran?.on.length)
  const ranLabel = !ran ? 'Seated on' : seat.closed ? 'Ran on' : 'Runs on'
  const ranWords = sanitizeText(ran ? seatRunsWords(seat) : seat.seatLabel)
  const worked = seatWorkedMs(seat.ran, Date.now())
  const details = <>
    <KeyValue variant="panel" inset="row" aria-label="Seat facts">
      {presentation === 'content' && <KeyValueRow label="Status">{seat.restored ? 'From a backup' : seat.closed ? 'Closed' : 'Open'}</KeyValueRow>}
      <KeyValueRow label="Agent">
        {seat.agent
          ? `${seat.agent.name} · ${originWords(seat.agent.origin, project)}`
          : `No Agent — a flow's ${seat.role ?? 'role'} seat`}
      </KeyValueRow>
      {presentation === 'content' && <KeyValueRow label={ranLabel}>{ranWords}</KeyValueRow>}
      {presentation === 'content' && worked !== null && <KeyValueRow label="Time worked">{formatDuration(worked)}</KeyValueRow>}
      {presentation === 'content' && seat.role && <KeyValueRow label="Role">{seat.role}</KeyValueRow>}
      {/* Each candidate passed over is named, with its reason beneath when there is one —
          never a count here and the same names again as loose lines below. */}
      {seat.passedOver.map((passed, index) =>
        <KeyValueRow key={index} label="Passed over" note={passedReason(passed) ?? undefined}>{passed.label}</KeyValueRow>)}
      <KeyValueRow label="Told it may">{orderWords(seat.standing)}</KeyValueRow>
      {seat.ceiling && <KeyValueRow label="Ceiling">{seatCeilingWords(seat.ceiling)}</KeyValueRow>}
      <KeyValueRow label="Checkout" title={seat.checkout.branch ?? undefined}>
        {seat.checkout.head
          ? `${namedById(seat.checkout.branch) ? 'its own branch' : seat.checkout.branch ?? 'a detached HEAD'} at ${shortSha(seat.checkout.head)}`
          : 'no commit yet'}
      </KeyValueRow>
      <KeyValueRow label="Folder" title={shortPath(seat.checkout.cwd, snapshot.home)}>{placeName({ path: seat.checkout.cwd, branch: seat.checkout.branch }) ?? folderName(seat.checkout.cwd)}</KeyValueRow>
      {room && <KeyValueRow label="Board">{seat.role ? `${room} · as ${seat.role}` : room}</KeyValueRow>}
      <KeyValueRow label="Opened">{when(seat.openedAt)}</KeyValueRow>
      {seat.closed && (
        <KeyValueRow label="Closed">{when(seat.closed.at)}</KeyValueRow>
      )}
      {seat.restored && (
        <KeyValueRow label="Restored">{when(seat.restored.at)}</KeyValueRow>
      )}
    </KeyValue>
    {seat.closed && <ToolProse>{closedWords(seat.closed.why)}</ToolProse>}
    {seat.restored && <ToolProse>This desk did not keep this seat, so it says nothing about what this conversation is here.</ToolProse>}
    <SeatAttachments seat={seat.id} historical={seat.closed !== null || seat.restored !== null} presentation={presentation} />
  </>
  if (presentation === 'content') return details
  return (
    <ToolSection label="Seat record" fold defaultOpen={false} value={seat.restored ? 'From a backup' : seat.closed ? 'Closed' : 'Open'}>
      <SummaryList surface="panel" aria-label="Seat summary">
        {/* A seat label ("Claude · Opus 5.5 · Extra high") is said whole and wraps. */}
        {seat.agent && !besideConversation && <SummaryItem label="Agent">{seat.agent.name}</SummaryItem>}
        <SummaryItem label={ranLabel}>{ranWords}</SummaryItem>
        {worked !== null && <SummaryItem label="Time worked">{formatDuration(worked)}</SummaryItem>}
        {seat.role && <SummaryItem label="Role">{seat.role}</SummaryItem>}
        {!besideConversation && <SummaryItem label="Ceiling">{seat.ceiling ? <InlineParts>
          <Chip size="sm" tone="neutral" title={ceilingTitle(seat.ceiling)}>{ceilingWords(seat.ceiling.level)}</Chip>
          <Chip size="sm" tone="neutral" title={ceilingTitle(seat.ceiling)}>{seat.ceiling.hold === 'held' ? 'Held' : 'Asked, not held'}</Chip>
        </InlineParts> : orderWords(seat.standing)}</SummaryItem>}
      </SummaryList>
      <ToolFold label="Details">
        {details}
      </ToolFold>
    </ToolSection>
  )
}
