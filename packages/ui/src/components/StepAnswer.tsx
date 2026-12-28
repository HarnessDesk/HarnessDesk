import { useId, useState } from 'react'
import { personAnswerWords } from '@harnessdesk/protocol'
import { ActionError, Button, InlineParts, Text, Textarea, useAnswerPress } from '../design'
import { wordOf } from '../lib/agents'
import { reviewDoorLabel, type StepAnswer as Answer, type StepDoor } from '../lib/needs-you'
import { sanitizeText } from '../lib/sanitize'
import { SEND_BACK_TO_WRITER, WriterFeedback } from './WriterFeedback'

const wordsOf = (answer: Answer): string => {
  if (answer.outcome === 'merged') return personAnswerWords(answer.outcome, null).title
  return answer.outcome === null ? 'Mark done' : sanitizeText(wordOf(answer.outcome))
}

/**
 * Answering a card a Flow addressed to a person: one button for each word its
 * role declares, an optional note the next step reads, and what each answer
 * will do, said before any is given.
 *
 * The same controls stand in the Overview's Needs-you rows and in the Run
 * inspector, and they make the request the board makes. A refusal stays on
 * screen with the answer it refused disabled, because the host does not yet
 * say beforehand what it will take; the other words stay open.
 */
export const StepAnswer = ({ door, waiting = false, onAnswer, onPickAttempt, onSendBack }: {
  door: StepDoor
  /** What the answer turns on is still being read, so none can be given yet; a note can. */
  waiting?: boolean
  /** Gives the answer; rejects with the host's refusal. */
  onAnswer: (card: number, outcome: string | null, note: string) => Promise<void>
  /** Opens the attempts this review step chooses between, over the view that asked. */
  onPickAttempt: (card: number) => void
  onSendBack?: ((card: number, feedback: string) => Promise<void>) | undefined
}) => {
  const effectId = useId()
  // It comes up when the run reaches the person, and the host takes no second answer.
  const press = useAnswerPress(door.kind === 'answer' ? `step ${door.card}` : undefined)
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [refused, setRefused] = useState<ReadonlySet<string>>(new Set())
  const [problem, setProblem] = useState<string | null>(null)
  const [writingFeedback, setWritingFeedback] = useState(false)
  if (door.kind !== 'answer') {
    return (
      <div data-slot="step-answer" data-kind="review"><InlineParts actionHeight>
        <Button variant="outline" onClick={() => onPickAttempt(door.card)}>
          {door.kind === 'review' ? reviewDoorLabel(door) : 'Answer…'}
        </Button>
        {door.kind === 'review' && door.sendBack && onSendBack && <>
          <Button variant="outline" onClick={() => setWritingFeedback(true)}>{SEND_BACK_TO_WRITER}…</Button>
          {writingFeedback && <WriterFeedback onClose={() => setWritingFeedback(false)} onSend={words => onSendBack(door.card, words)} />}
        </>}
      </InlineParts></div>
    )
  }
  const effects = door.answers.flatMap((one) => one.effect === null ? [] : [one.effect])
  const give = async (answer: Answer): Promise<void> => {
    setBusy(true)
    setProblem(null)
    try {
      await onAnswer(door.card, answer.outcome, note.trim())
    } catch (error) {
      setRefused((was) => new Set(was).add(answer.outcome ?? ''))
      setProblem(error instanceof Error && error.message ? error.message : `The host did not take that answer on #${door.card}; the card is as it was.`)
    } finally {
      setBusy(false)
    }
  }
  return (
    <div data-slot="step-answer" data-kind="answer" ref={press.ref} {...press.guard} className="flex min-w-0 flex-col gap-2">
      {effects.length > 0 && (
        <div data-slot="step-effect" id={effectId}>
          <Text as="p" role="meta" className="[overflow-wrap:anywhere]">{sanitizeText(effects.join(' '))}</Text>
        </div>
      )}
      {/* The note wraps and grows, so a request of several parts is read whole before it is sent (sam-57). */}
      <Textarea
        aria-label="Note" placeholder="Add a note (optional)" controlSize="note"
        title="Kept on the card as your handoff, which the next step reads."
        value={note} disabled={busy} onChange={(event) => setNote(event.target.value)}
      />
      <div className="flex flex-wrap items-center gap-2">
        <div role="group" aria-label="Your answer" {...(effects.length > 0 ? { 'aria-describedby': effectId } : {})} className="flex flex-wrap items-center gap-2">
          {door.answers.map((answer) => (
            <Button
              key={answer.outcome ?? ''} data-answer="" variant="outline" disabled={busy || waiting || refused.has(answer.outcome ?? '')}
              {...(answer.effect === null ? {} : { title: sanitizeText(answer.effect) })}
              onClick={() => void give(answer)}
            >
              {wordsOf(answer)}
            </Button>
          ))}
        </div>
      </div>
      {problem !== null && <ActionError>{problem}</ActionError>}
    </div>
  )
}
