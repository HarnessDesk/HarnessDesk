import { useRef, useState } from 'react'
import { WRITER_FEEDBACK_LIMIT } from '@harnessdesk/protocol'
import { ActionError, Button, Dialog, Field, Textarea } from '../design'

export const SEND_BACK_TO_WRITER = 'Send back to the writer'

export const WriterFeedback = ({ onSend, onClose }: {
  onSend: (feedback: string) => Promise<void>
  onClose: () => void
}) => {
  const [feedback, setFeedback] = useState('')
  const [problem, setProblem] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const sending = useRef(false)
  const send = async (): Promise<void> => {
    if (!feedback.trim() || sending.current) return
    sending.current = true
    setBusy(true)
    setProblem(null)
    try {
      await onSend(feedback)
      onClose()
    } catch (error) {
      setProblem(error instanceof Error ? error.message : 'The change could not be sent back.')
    } finally {
      sending.current = false
      setBusy(false)
    }
  }
  return <Dialog title={SEND_BACK_TO_WRITER}
    description="The writer gets your feedback. The revision goes through review before it comes back to you."
    onClose={() => { if (!sending.current) onClose() }}
    footer={<>
      <Button variant="default" disabled={busy || !feedback.trim()} onClick={() => void send()}>{busy ? 'Sending…' : SEND_BACK_TO_WRITER}</Button>
      <Button variant="secondary" disabled={busy} onClick={onClose}>Cancel</Button>
    </>}>
    <Field label="What should the writer change?">
      {field => <Textarea {...field} controlSize="note" maxLength={WRITER_FEEDBACK_LIMIT}
        value={feedback} disabled={busy} onChange={event => setFeedback(event.target.value)} />}
    </Field>
    {problem && <ActionError>{problem}</ActionError>}
  </Dialog>
}
