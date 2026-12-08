import { useState } from 'react'

import { Button } from '../ui/button'
import { Textarea } from '../ui/textarea'
import { PopoverSurface } from './Popover'
import styles from './SelectionAction.module.css'

/**
 * A selection keeps focus while its actions float above the selected text:
 * ask about it in the conversation and, on a change, write a note on it that
 * waits with the others until they are sent to the agent.
 */
export const SelectionAction = ({ id, rect, onAsk, onNote, noting = false, onDismiss }: {
  readonly id?: string
  readonly rect: DOMRect
  readonly onAsk: () => void
  /** Offered where the selected lines can carry a note for the agent. */
  readonly onNote?: (note: string) => void
  /** Opens with the note field already showing: the person asked for a note, not for the choice. */
  readonly noting?: boolean
  readonly onDismiss: () => void
}) => {
  const [note, setNote] = useState<string | null>(noting && onNote ? '' : null)
  const save = (): void => {
    if (!note?.trim()) return
    onNote?.(note)
    setNote(null)
  }
  return <PopoverSurface id={id} rect={rect} onDismiss={onDismiss}>
    {note === null ? <>
      <Button variant="ghost" size="sm" title="Put the selection in your message as a quote, to ask about it now" onClick={onAsk}>Quote in message ⌘L</Button>
      {onNote && <Button variant="ghost" size="sm" title="Write what should change here. Notes wait until you send them to the agent." onClick={() => setNote('')}>Add note…</Button>}
    </> : <div className={styles.note}>
      <Textarea
        aria-label="Note for the agent"
        rows={2}
        autoFocus
        placeholder="What should change here?"
        value={note}
        // The surface keeps the selection by refusing focus moves; the note field is the one place that must take it.
        onMouseDown={event => event.stopPropagation()}
        onChange={event => setNote(event.target.value)}
        onKeyDown={event => { if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) { event.preventDefault(); save() } }}
      />
      <div className={styles.actions}>
        <Button variant="ghost" size="sm" onClick={() => setNote(null)}>Cancel</Button>
        <Button variant="default" size="sm" disabled={!note.trim()} onClick={save}>Add note</Button>
      </div>
    </div>}
  </PopoverSurface>
}
