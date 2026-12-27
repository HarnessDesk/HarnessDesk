import { useState } from 'react'
import type { FailedStart } from '@harnessdesk/protocol'
import { Button, Dialog, Text } from '../design'
import { homeRelativeText, shortPath } from '../lib/paths'
import { folderName } from '../lib/projects'
import { useSnapshot, useStore } from '../state/context'

export const FailedStartDialog = ({ start, onClose }: { start: FailedStart; onClose: () => void }) => {
  const store = useStore()
  const { home } = useSnapshot()
  const [busy, setBusy] = useState<'retry' | 'discard' | null>(null)
  const act = async (action: 'retry' | 'discard') => {
    setBusy(action)
    try {
      if (action === 'retry') await store.retryFailedStart(start.id)
      else await store.discardFailedStart(start.id)
    } finally {
      setBusy(null)
    }
  }
  const attachments = start.input.flatMap(part => {
    switch (part.type) {
      case 'text': return part.deskContext ? ['Context'] : []
      case 'image': return [part.name ?? 'Image']
      case 'localImage': return [shortPath(part.path, home)]
      default: return [part.name]
    }
  })
  const folder = start.place.cwd
  const location = start.session ? 'Folder' : start.place.worktree ? 'New worktree in' : 'Starts in'
  return <Dialog title="First message not sent" size="md" onClose={onClose} description={homeRelativeText(start.detail, home)} scrollDescription
    footer={<>
      <Button disabled={busy !== null} onClick={() => void act('retry')}>{busy === 'retry' ? 'Retrying…' : 'Retry send'}</Button>
      <Button variant="secondary" onClick={onClose}>Cancel</Button>
    </>}
    footerAside={<Button variant="quiet" disabled={busy !== null} onClick={() => void act('discard')}>Discard message</Button>}>
    {start.text && <Text as="p" role="prose" className="whitespace-pre-wrap break-words">{start.text}</Text>}
    {attachments.length > 0 && <Text as="p" className="break-words">Attached {attachments.join(', ')}</Text>}
    <Text as="p" title={folder ? shortPath(folder, home) : undefined}>{location} {folder ? folderName(folder) : 'Chats'}</Text>
  </Dialog>
}
