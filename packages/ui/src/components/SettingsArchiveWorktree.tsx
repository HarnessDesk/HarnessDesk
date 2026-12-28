import { useDestinationActive } from '../panels/destination-page'
import { useEffect, useRef, useState } from 'react'

import type { ArchiveWorktreeMode } from '@harnessdesk/protocol'

import { RowChoice, Rows, Section } from '../design'
import { useStore } from '../state/context'

/**
 * The three answers. Only the consequence a label cannot carry earns a second
 * line: what Unarchive finds afterwards differs between them, and it is the
 * thing a person weighing the choice needs.
 */
export const ARCHIVE_WORKTREE_CHOICES: readonly { readonly value: ArchiveWorktreeMode; readonly title: string; readonly desc?: string }[] = [
  { value: 'keep', title: 'Keep the worktree', desc: 'Its folder stays on disk until you remove it.' },
  { value: 'remove', title: 'Remove the worktree, keep its branch', desc: 'Restoring the conversation puts the worktree back from its branch.' },
  { value: 'removeAndDeleteMerged', title: 'Remove the worktree, and its branch once merged',
    desc: 'An unmerged branch stays. Restoring a conversation whose branch went opens it in the main checkout.' },
]

/**
 * What archiving does with a conversation's own worktree, and the branch it
 * was cut on (#2447). Removing it and keeping the branch is the default and
 * what archiving has always done; a branch with work the main checkout's
 * branch lacks is never deleted from here.
 */
export const ArchiveWorktreeSection = () => {
  const destinationActive = useDestinationActive()
  const store = useStore()
  const saving = useRef(false)
  const readRevision = useRef(0)
  const [mode, setMode] = useState<ArchiveWorktreeMode | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!destinationActive || saving.current) return
    const revision = ++readRevision.current
    let live = true
    setMode(null)
    void store.loadArchiveWorktree().then((next) => {
      if (live && revision === readRevision.current && !saving.current) setMode(next)
    })
    return () => { live = false }
  }, [destinationActive, store])

  const choose = async (next: ArchiveWorktreeMode): Promise<void> => {
    if (mode === null || saving.current || next === mode) return
    readRevision.current++
    saving.current = true
    const before = mode
    setMode(next)
    setBusy(true)
    try {
      // A write that did not land puts the choice back.
      if (!await store.setArchiveWorktree(next)) setMode(before)
    } finally {
      saving.current = false
      setBusy(false)
    }
  }

  const disabled = mode === null || busy
  return (
    <Section title="When a conversation is archived, its worktree" description="One with uncommitted work or files of its own, or that another conversation uses, always stays.">
      <Rows role="radiogroup" aria-label="What archiving does with a conversation's worktree">
        {ARCHIVE_WORKTREE_CHOICES.map((choice) => (
          <RowChoice
            key={choice.value}
            title={choice.title}
            {...(choice.desc ? { desc: choice.desc } : {})}
            selected={mode === choice.value}
            disabled={disabled}
            onClick={() => void choose(choice.value)}
          />
        ))}
      </Rows>
    </Section>
  )
}
