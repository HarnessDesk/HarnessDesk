import { useState } from 'react'

import type { SessionKey } from '@harnessdesk/protocol'

import { ActionError, Button, Note, Row, Rows } from '../design'
import { composeLineNotes, lineNotes, useLineNotes } from '../lib/line-notes'
import { useStore } from '../state/context'
import type { AppStore } from '../state/store'
import { CrossIcon } from './Icons'

/** Every note on a conversation's diff, as one message to its agent. Only what the agent took leaves the list. */
export const sendLineNotes = async (store: AppStore, key: SessionKey): Promise<void> => {
  const notes = lineNotes.of(key)
  if (notes.length === 0) return
  if (await store.queue([{ type: 'text', text: composeLineNotes(notes) }], key)) lineNotes.clear(key)
}

/**
 * Where a diff's picked lines take a note for this conversation's agent: kept
 * with the others to send later, or sent now with them from the note editor
 * itself, so the send is not a button somewhere else on the page (blind test
 * round 24). Nothing when the diff is not this conversation's.
 */
export const useLineNoteTarget = (key: SessionKey | null): {
  readonly addNote?: (quoted: string, note: string) => void
  readonly sendNote?: (quoted: string, note: string) => void
} => {
  const store = useStore()
  if (!key) return {}
  return {
    addNote: (quoted, note) => lineNotes.add(key, quoted, note),
    sendNote: (quoted, note) => {
      lineNotes.add(key, quoted, note)
      void sendLineNotes(store, key).catch((error: unknown) =>
        store.notice('error', error instanceof Error && error.message ? error.message : 'The notes could not be sent. They are kept on the diff.'))
    },
  }
}

/**
 * The notes written on a conversation's diff so far, and the one action that
 * sends them: all together, as one message to that conversation's agent
 * through the same door the message box uses. Draws nothing until there is a
 * note, so a diff nobody annotates looks as it did.
 */
export const LineNotes = ({ sessionKey }: { sessionKey: SessionKey | null }) => {
  const store = useStore()
  const notes = useLineNotes(sessionKey)
  const [sending, setSending] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  if (!sessionKey || notes.length === 0) return null
  const send = async (): Promise<void> => {
    setSending(true)
    setProblem(null)
    try {
      // Only what the agent took leaves the list; a refusal keeps every note.
      await sendLineNotes(store, sessionKey)
    } catch (error) {
      setProblem(error instanceof Error && error.message ? error.message : 'The notes could not be sent. They are kept here.')
    } finally { setSending(false) }
  }
  return (
    <div data-slot="line-notes">
      <Note action={<>
        <Button variant="default" size="sm" disabled={sending} onClick={() => void send()}>
          {notes.length === 1 ? 'Send note to agent' : `Send ${notes.length} notes to agent`}
        </Button>
        <Button variant="ghost" size="sm" disabled={sending} onClick={() => lineNotes.clear(sessionKey)}>Clear</Button>
      </>}>
        {notes.length === 1 ? '1 note on this diff' : `${notes.length} notes on this diff`}
      </Note>
      {problem !== null && <ActionError>{problem}</ActionError>}
      <Rows>
        {notes.map(one => {
          const where = one.quoted.split('\n')[0]!
          return <Row key={one.id} density="compact" kind="record" title={where} desc={one.note} control={
            <Button variant="ghost" size="icon-xs" aria-label={`Remove note on ${where}`} onClick={() => lineNotes.remove(sessionKey, one.id)}>
              <CrossIcon size={11} />
            </Button>} />
        })}
      </Rows>
    </div>
  )
}
