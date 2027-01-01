import { Fragment, useState } from 'react'

import { seatRunsWords, seatWorkedMs, type GoalCitation, type GoalKept, type GoalReceipt as GoalReceiptRecord, type GoalReceiptMember } from '@harnessdesk/protocol'

import { Dialog, FormStack, Note, Row, RowButton, Rows, SectionHead, StateMark, SummaryItem, SummaryList, Text } from '../design'
import { SeatFace, type SeatFaceIdentity } from './AgentCards'
import { shortSha } from '../lib/evidence'
import { formatDuration } from '../lib/duration'
import { findingState } from '../lib/findings'
import { stepName } from '../lib/flow-model'
import { intakeStopWords } from '../lib/intake'
import { sanitizeText } from '../lib/sanitize'
import { InsightCost } from './InsightCost'
import { MemoryCitation } from './MemoryCitation'

export interface GoalReceiptProps {
  readonly receipt: GoalReceiptRecord | Omit<GoalReceiptRecord, 'id' | 'wrappedAt'>
  readonly root: string
  /** In a dialog, whose own gaps its parts then take; on a page they keep the page's. */
  readonly inDialog?: boolean
  /** Read from the same runtime/account facts as the Agents rail, keyed by Seat rather than conversation. */
  readonly faces?: ReadonlyMap<string, SeatFaceIdentity>
  /** Supplied by the receipt owner after an explicit Insight read; omitted by previews and isolated renderers. */
  readonly insight?: Omit<import('./InsightCost').InsightCostProps, 'onSeat' | 'onSession' | 'onMessage'>
  /** Findings this receipt froze that a person may still carry forward — omitted once none are unresolved. */
  readonly onOpenFinding?: (id: string) => void
}

/** The agent and what it ran on, from what the receipt froze: never what was asked for. */
const ranOn = (member: GoalReceiptMember): string => sanitizeText(seatRunsWords(member))

/**
 * A Seat's name, in the receipt's own words — `agent.name · what it ran on`
 * when an Agent held it, what it ran on alone when a flow seated a runtime with
 * none. Null when `members` has nothing for this Seat: an older receipt,
 * wrapped before the field existed; or a restored Seat, which a wrap's
 * `members` excludes the same way it excludes it from `seats` — evidence
 * that Seat produced falls back further, to its own recorded `seatLabel`.
 */
const nameOf = (members: GoalReceiptRecord['members'], seat: string): string | null => {
  const member = members?.find((one) => one.seat === seat)
  if (!member) return null
  if (!member.agent) return ranOn(member)
  if (!member.seatLabel || member.seatLabel === member.agent) return member.agent
  return `${member.agent} · ${ranOn(member)}`
}

/**
 * What stays, whose it was and why, in one line: "Writer’s and Reviewer’s branches: commits that were not merged". The
 * count stands where the names do not give it: two lanes of one Agent, more than three Seats, or a Seat nobody knows.
 */
export const keptLine = ({ what, names, seats = [], why }: GoalKept, members: GoalReceiptRecord['members']): string => {
  const things = what === 'branch' ? (names.length === 1 ? 'branch' : 'branches') : names.length === 1 ? 'worktree' : 'worktrees'
  // The Agent's name alone, where the Team had it once.
  const short = (seat: string): string | null => {
    const agent = members?.find(one => one.seat === seat)?.agent
    return agent && members!.filter(one => one.agent === agent).length === 1 ? agent : nameOf(members, seat)
  }
  const known = seats.map(short), owners = [...new Set(known)]
  if (!owners.length || owners.length > 3 || known.includes(null)) return `${names.length} ${things}: ${why}`
  const whose = owners.map(name => `${name}’s`)
  const all = whose.length > 1 ? `${whose.slice(0, -1).join(', ')} and ${whose.at(-1)}` : whose[0]
  return `${all} ${owners.length === names.length ? '' : `${names.length} `}${things}: ${why}`
}

export const GoalReceipt = ({ receipt, insight, faces, onOpenFinding, inDialog = false }: GoalReceiptProps) => {
  const [opened, setOpened] = useState<GoalCitation | null>(null)
  const Stack = inDialog ? FormStack : Fragment
  return (
  <div data-slot="goal-receipt"><Stack>
    {receipt.intake && <Note>{`Opened ${receipt.intake.label}.`}</Note>}
    {receipt.intake?.stop && (
      <Note tone="warn">{`${intakeStopWords(receipt.intake.stop.reason)} ${receipt.intake.stop.detail}`}</Note>
    )}
    <Text as="div" role="prose" data-receipt-summary="" className="whitespace-pre-line">{receipt.summary}</Text>
    {receipt.findings && receipt.findings.findings.length > 0 ? (
      <>
        <SectionHead name="Findings" />
        <Rows>
          {receipt.findings.findings.map((finding) => {
            const { state, word } = findingState(finding)
            const title = <span title={`#${finding.id}`}>{finding.title || 'Untitled finding'}</span>
            const mark = <StateMark state={state}>{word}</StateMark>
            return onOpenFinding
              ? <RowButton kind="record" layout="record" key={finding.id} title={title} control={mark} onClick={() => onOpenFinding(finding.id)} />
              : <Row kind="record" layout="record" key={finding.id} title={title} control={mark} />
          })}
        </Rows>
        {receipt.findings.overrides.length > 0 ? (
          <>
            <SectionHead level="label" name="Person overrides" />
            <Rows>
              {receipt.findings.overrides.map((override, index) => (
                <Row
                  key={`${override.run}:${override.round}:${index}`}
                  title={`Round ${override.round} · ${override.findings.length} unresolved`}
                  desc={override.reason}
                />
              ))}
            </Rows>
          </>
        ) : null}
      </>
    ) : null}
    {receipt.cards.length > 0 ? <>
    <SectionHead name="Work" />
    <Rows>
      {receipt.cards.map((card) => {
        const member = receipt.members?.find((one) => one.seat === card.seat)
        return <Row
          kind="record"
          layout="record"
          key={card.id}
          title={<span className="inline-flex flex-wrap items-baseline gap-2"><Text role="meta" numeric>#{card.id}</Text><span>{card.title?.trim() || 'Card title not recorded'}</span></span>}
          {...(card.reason ? { desc: card.reason } : {})}
          control={<span className="inline-flex flex-wrap items-center justify-end gap-x-(--hd-space-6)">
            {member && <SeatFace name={member.agent ?? ranOn(member)} {...faces?.get(member.seat)} />}
            <StateMark state={card.resolution === 'finished' ? 'done' : 'quiet'}>{card.resolution === 'finished' ? 'Done' : card.notKept ? 'Not kept' : 'Dropped'}</StateMark>
          </span>}
        />
      })}
    </Rows>
    </> : null}
    {receipt.answers.length > 0 ? (
      <>
        <SectionHead name="Answers" />
        <Rows>
          {receipt.answers.map((answer, index) => {
            const member = receipt.members?.find((one) => one.seat === answer.seat)
            const ran = member?.agent && member.seatLabel && member.seatLabel !== member.agent ? ranOn(member) : null
            const worked = seatWorkedMs(member?.ran, 0)
            return <Row
              key={`${answer.seat}:${index}`}
              title={<SeatFace name={member ? member.agent ?? ranOn(member) : answer.seat} {...faces?.get(answer.seat)} meta={<>
                {member?.role && <Text role="muted">{stepName(member.role)}</Text>}
                {ran && <Text role="muted">{member?.role ? '· ' : ''}{ran}</Text>}
                {worked !== null && <Text role="muted">{member?.role || ran ? '· ' : ''}{formatDuration(worked)}</Text>}
              </>} description={<>
                <Text role="prose" className="block whitespace-pre-wrap">{answer.text || 'No answer was recorded.'}</Text>
                {(answer.partial || answer.stopReason) && <Text role="muted" className="block" tone={answer.partial ? 'warning' : undefined}>
                  {answer.partial ? `Partial${answer.stopReason ? ` · ${answer.stopReason}` : ''}` : answer.stopReason}
                </Text>}
              </>} />}
            />
          })}
        </Rows>
      </>
    ) : null}
    {receipt.evidence.length > 0 ? (
      <>
        <SectionHead name="Evidence" />
        <Rows>{receipt.evidence.map((id) => {
          const ref = receipt.evidenceSeats?.find((one) => one.id === id)
          // A restored Seat has no entry in `members` — fall back to the
          // label this evidence's own reference carried, from the Seat's
          // own record, before an id with no name behind it at all.
          const name = ref === undefined
            ? null
            : ref.seat === null ? 'Observed by the desk' : nameOf(receipt.members, ref.seat) ?? ref.seatLabel ?? null
          return <Row key={id} title={name ?? id} desc={name ? id : 'Recorded evidence ID'} truncateDesc={name !== null} />
        })}</Rows>
      </>
    ) : null}
    {receipt.revisions.length > 0 ? (
      <>
        <SectionHead name="Revisions" />
        <Rows>{receipt.revisions.map((revision) => <Row key={revision.cwd} title={revision.cwd} desc={revision.head ?? 'Revision was not recorded'} />)}</Rows>
      </>
    ) : null}
    {receipt.kept && receipt.kept.length > 0 ? (
      <>
        <SectionHead name="Kept" />
        <Rows>{receipt.kept.map((one) => <Row key={`${one.what}:${one.why}`} title={keptLine(one, receipt.members)} desc={`${one.todo ? `${one.todo} ` : ''}${one.names.join(', ')}`} />)}</Rows>
      </>
    ) : null}
    {/* A Team wrapped before the desk looked at what stays says what was recorded then. */}
    {!receipt.kept && receipt.lanes.length > 0 ? (
      <>
        <SectionHead name="Retained lanes" />
        <Rows>{receipt.lanes.map((lane) => <Row key={lane.lane} title={lane.cwd} desc={lane.dirty === true ? 'Dirty checkout retained' : lane.dirty === false ? 'Clean checkout retained' : 'Checkout state was not recorded'} />)}</Rows>
      </>
    ) : null}
    {receipt.citations.length > 0 ? (
      <>
        <SectionHead name="Citations" />
        <Rows>
          {receipt.citations.map((citation) => (
            <RowButton
              key={`${citation.receipt}:${citation.path}`}
              title={citation.path}
              desc={`Receipt ${citation.receipt} at ${shortSha(citation.at)}`}
              onClick={() => setOpened(citation)}
            />
          ))}
        </Rows>
      </>
    ) : null}
    {receipt.gaps.length > 0 ? (
      <>
        <SectionHead name="Gaps" />
        <Rows>{receipt.gaps.map((gap) => <Row key={gap} title={<Text role="prose" tone="warning">{gap}</Text>} />)}</Rows>
      </>
    ) : null}
    {'wrappedAt' in receipt && <>
      <SectionHead name="Record" />
      <SummaryList>
        <SummaryItem label="Findings">{receipt.findings ? receipt.findings.findings.length || 'None' : 'Not recorded'}</SummaryItem>
        <SummaryItem label="Wrapped">{new Date(receipt.wrappedAt).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })} <Text role="muted">· this page shows the Team as it was then</Text></SummaryItem>
      </SummaryList>
    </>}
    {'id' in receipt && insight ? <InsightCost {...insight} detailOnly /> : null}
    {opened && (
      <Dialog title={opened.path} size="lg" onClose={() => setOpened(null)}>
        <MemoryCitation root={opened.project} goal={null} citation={opened} />
      </Dialog>
    )}
  </Stack></div>
  )
}
