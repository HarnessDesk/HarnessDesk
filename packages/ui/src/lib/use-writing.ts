import { useEffect, useState } from 'react'

import type { AgentItem } from '@harnessdesk/protocol'

/**
 * How long a message may sit still before the pause reads as thinking rather
 * than writing. Tokens arrive many times a second; a message that has not
 * grown for this long is finished, whether or not the runtime said so.
 */
export const WRITING_QUIET_MS = 3_000

/**
 * Whether a running turn's last item is a message still being written — the
 * one question both the live line ("Thinking" or nothing) and the answer's
 * caret ask, so they can never disagree.
 *
 * A message the runtime marked complete is not being written; one that
 * stopped growing a few seconds ago is not either. ACP agents never say a
 * message ended, so a long think after a finished sentence would otherwise
 * read as more writing to come. Pass `undefined` when the turn is not running.
 */
export const useWriting = (last: AgentItem | undefined): boolean => {
  const message = last?.type === 'assistantMessage' ? last : undefined
  const mark = message && message.completedAt === undefined ? `${message.id}:${message.text.length}` : null
  const [quiet, setQuiet] = useState<string | null>(null)
  useEffect(() => {
    if (mark === null) return
    const timer = window.setTimeout(() => setQuiet(mark), WRITING_QUIET_MS)
    return () => window.clearTimeout(timer)
  }, [mark])
  return mark !== null && quiet !== mark
}
