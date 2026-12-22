import { useEffect, useRef, useState } from 'react'
import { ActionError, ConfirmDialog, FormStack } from '../design'
import { sanitizeText } from '../lib/sanitize'

export interface StopSeatDialogProps {
  readonly name: string
  /** Whether the Seat is inside a turn now, and whether its agent can be interrupted in one. */
  readonly busy: boolean
  readonly interrupt: boolean
  /** The unfinished card it holds for a Run that is going on: stopping the Seat makes that Run wait. */
  readonly card: number | null
  readonly onStop: () => Promise<unknown>
  readonly onClose: () => void
}

/** One Seat stops and closes. What it said stays; what it held is said before the person agrees. */
export const StopSeatDialog = ({ name, busy, interrupt, card, onStop, onClose }: StopSeatDialogProps) => {
  const [stopping, setStopping] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const active = useRef(false)
  useEffect(() => { active.current = true; return () => { active.current = false } }, [])
  const stop = async (): Promise<void> => {
    if (stopping) return
    setStopping(true)
    setProblem(null)
    try {
      await onStop()
      if (active.current) onClose()
    } catch (error) {
      if (active.current) setProblem(error instanceof Error && error.message ? error.message : 'The seat could not be stopped. Try again.')
    } finally {
      if (active.current) setStopping(false)
    }
  }
  return <ConfirmDialog title={`Stop ${sanitizeText(name)}?`} confirmLabel="Stop seat" cancelLabel="Keep it"
    busy={stopping} busyLabel="Stopping…" onConfirm={() => void stop()} onCancel={onClose}>
    <FormStack>
      <p>{!busy ? 'This seat closes now.' : interrupt ? 'Its turn ends now and the seat closes.' : 'The seat closes when its current turn ends.'} Its conversation is kept.</p>
      {card !== null && <p>It holds card #{card}, so the Run will wait for you. Stop the Run, or run it again.</p>}
      {problem && <ActionError>{sanitizeText(problem)}</ActionError>}
    </FormStack>
  </ConfirmDialog>
}
