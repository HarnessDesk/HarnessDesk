import { ActionError, ApprovalCode, ApprovalMeta, Button, Chip, ListRow, Text, useAnswerPress } from '../design'
import type { ApprovalDetail, NeedsYouAnswers } from '../lib/needs-you'
import { folderName } from '../lib/projects'
import { OUTSIDE } from '../lib/request-reach'
import { sanitizeHtml, sanitizeText } from '../lib/sanitize'
import type { NeedsYouItem } from '../lib/team-overview'
import { StepAnswer } from './StepAnswer'

/** Agent words stay plain text, with the transcript's sanitation boundary. */
const words = (value: string): string => {
  const box = document.createElement('template')
  box.innerHTML = sanitizeHtml(value)
  return box.content.textContent ?? ''
}

/** How many of a long list a row names before it says how many more. */
const LISTED = 6

const FolderMeta = ({ path, name, outside }: { path: string; name: string | undefined; outside: boolean }) => {
  const clean = sanitizeText(path)
  return <ApprovalMeta label={outside ? `${OUTSIDE.toLowerCase()}, in` : 'in'} kind="folder" title={clean}>{name ? sanitizeText(name) : folderName(clean)}</ApprovalMeta>
}

const Detail = ({ detail }: { detail: ApprovalDetail }) => (
  <>
    {detail.reason && <Text role="meta" as="div" className="[overflow-wrap:anywhere]">{sanitizeText(detail.reason)}</Text>}
    {detail.code !== undefined && <ApprovalCode>{sanitizeText(detail.code)}</ApprovalCode>}
    {detail.inputTo && (
      <div className="flex min-w-0 flex-col gap-1">
        <Text role="meta" as="div"><Text role="meta" ink="secondary">To</Text></Text>
        <ApprovalCode>{sanitizeText(detail.inputTo.command)}</ApprovalCode>
      </div>
    )}
    {detail.folder && <FolderMeta path={detail.folder} name={detail.folderCalled} outside={detail.folderOutside === true} />}
    {detail.lists?.map((list) => {
      // A long change is counted; a folder or a host is what is being allowed, and each is named.
      const named = list.label === 'Files' ? LISTED : list.items.length
      return (
        <Text key={list.label} role="meta" as="div" className="[overflow-wrap:anywhere]" title={sanitizeText(list.items.join('\n'))}>
          <Text role="meta" ink="secondary">{list.label}</Text>{' '}
          {sanitizeText(list.items.slice(0, named).join(', '))}{list.items.length > named ? `, and ${list.items.length - named} more` : ''}
        </Text>
      )
    })}
  </>
)

/**
 * One thing the Team is waiting on a person for, with the way to answer it.
 *
 * A person's card is answered with its step's own controls; an approval or a
 * question offers the agent's own choices, and sends the decision the docked
 * approval sends, so whichever door answers first wins. What is being approved
 * is shown with it. Where nothing can answer (no door, or none given) the row
 * is the sentence alone, as it was.
 */
export const NeedsYouRow = ({ item, name, answers, onOpenSeat }: {
  item: NeedsYouItem
  /** The Seat that asks, when there is one. */
  name: string | null
  answers?: NeedsYouAnswers | undefined
  onOpenSeat?: ((seat: string) => void) | undefined
}) => {
  const step = answers && item.kind === 'card' && item.card !== null ? answers.stepDoor(item.card) : null
  const request = answers && item.approval !== undefined && item.sessionKey !== undefined
    ? answers.approvalDoor(item.approval, item.sessionKey)
    : null
  const refusals = request && answers
    ? answers.approvalRefusals(request.key, request.approval)
    : []
  const seat = item.seat
  const press = useAnswerPress(request ? JSON.stringify([request.key, item.approval]) : undefined)
  const controls = step && answers
    ? <StepAnswer door={step} onAnswer={answers.answerStep} onPickAttempt={answers.pickAttempt} onSendBack={answers.sendBack} />
    : request && answers && item.approval !== undefined
      ? (
        <div data-slot="request-answer" ref={press.ref} {...press.guard} className="flex min-w-0 flex-col gap-2">
          <Detail detail={request.detail} />
          <div role="group" aria-label="Your answer" className="flex flex-wrap items-center gap-2">
            {request.choices.map((choice) => (
              <Button
                key={choice.id} data-answer="" variant={choice.primary ? 'default' : 'outline'}
                disabled={refusals.some((refusal) => refusal.choiceId === choice.id)}
                {...(choice.title ? { title: sanitizeText(choice.title) } : {})}
                onClick={() => { void answers.respond(request.key, request.approval, choice.decision, choice.id) }}
              >
                {sanitizeText(choice.label)}
              </Button>
            ))}
            {request.elsewhere && onOpenSeat && seat !== null && (
              <Button variant="default" onClick={() => onOpenSeat(seat)}>Answer in the conversation</Button>
            )}
          </div>
          {refusals.map((refusal) => <ActionError key={refusal.choiceId}>{sanitizeText(refusal.message)}</ActionError>)}
        </div>
      )
      : undefined
  return (
    <ListRow
      data-kind={item.kind}
      wrapTitle={item.kind === 'card'}
      title={(
        <span className={item.kind === 'card' ? 'flex min-w-0 flex-wrap items-center gap-2' : 'flex min-w-0 items-center gap-2'}>
          {item.kind === 'card' && <Text role="subject">{words(item.summary)}</Text>}
          {name && <Text role="member" truncate>{words(name)}</Text>}
          <Chip tone="warning">{item.kind === 'card' ? `#${item.card}` : item.kind === 'question' ? 'Question' : 'Approval'}</Chip>
          {request?.detail.inputTo && <Chip tone="neutral">stdin</Chip>}
        </span>
      )}
      subtitle={item.kind === 'card' ? undefined : words(item.summary)} wrapSubtitle meta={controls}
    />
  )
}
