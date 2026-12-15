import { useState } from 'react'

import { NoteIcon, QuoteIcon } from '../../components/Icons'
import { Button } from '../ui/button'
import { Textarea } from '../ui/textarea'
import { PopoverSurface } from './Popover'
import styles from './SelectionAction.module.css'

/**
 * A selection keeps focus while its actions float above the selected text:
 * ask about it in the conversation and, on a change, write a note on it that
 * waits with the others until they are sent to the agent.
 */
export const SelectionAction = ({ id, rect, onAsk, onNote, onSend, noting = false, onDismiss }: {
  readonly id?: string
  readonly rect: DOMRect
  readonly onAsk: () => void
  /** Offered where the selected lines can carry a note for the agent. */
  readonly onNote?: (note: string) => void
  /** Adds the note and sends it, with every note kept so far, to the agent now. */
  readonly onSend?: (note: string) => void
  /** Opens with the note field already showing: the person asked for a note, not for the choice. */
  readonly noting?: boolean
  readonly onDismiss: () => void
}) => {
  const [note, setNote] = useState<string | null>(noting && onNote ? '' : null)
  const save = (send = false): void => {
    if (!note?.trim()) return
    if (send && onSend) onSend(note)
    else onNote?.(note)
    setNote(null)
  }
  return <PopoverSurface id={id} rect={rect} onDismiss={onDismiss}>
    {note === null ? <>
      {/* Two different acts that read alike as words (blind test round 24): each has its own glyph and its hover says the consequence. */}
      <Button variant="ghost" size="sm" title="Puts the selection in your next message as a quote" onClick={onAsk}><QuoteIcon size={14} />Quote in message ⌘L</Button>
      {onNote && <Button variant="ghost" size="sm" title="Pins a note to these lines for the agent" onClick={() => setNote('')}><NoteIcon size={14} />Add note…</Button>}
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
        <Button variant={onSend ? 'outline' : 'default'} size="sm" disabled={!note.trim()} title="Keeps this note with the others until you send them to the agent" onClick={() => save()}>Add to notes</Button>
        {/* Sending is the act the note is for, so it is the filled button, beside the words. */}
        {onSend && <Button variant="default" size="sm" disabled={!note.trim()} title="Sends this note, with any others on this diff, to the agent now" onClick={() => save(true)}>Send note to agent</Button>}
      </div>
    </div>}
  </PopoverSurface>
}
