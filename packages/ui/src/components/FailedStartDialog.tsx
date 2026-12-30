import { useState } from 'react'
import type { FailedStart } from '@harnessdesk/protocol'
import { Button, ConfirmDialog, Dialog, Text } from '../design'
import { homeRelativeText, shortPath } from '../lib/paths'
import { folderName } from '../lib/projects'
import { usePlaceName } from '../lib/session-branches'
import { useSnapshot, useStore } from '../state/context'
import { startNeeds } from '../state/first-start'

export const FailedStartDialog = ({ start, onClose }: { start: FailedStart; onClose: () => void }) => {
  const store = useStore()
  const { home, pendingFailedStarts } = useSnapshot()
  const placeName = usePlaceName()
  const unconfirmed = start.session && start.delivery !== 'ready'
  const pending = pendingFailedStarts.get(start.id)
  const needs = unconfirmed ? null : startNeeds(start)
  const why = needs === 'place' ? `${start.needs ? `${start.detail} ` : ''}Choose where it starts in the message box.`
    : needs === 'chat' ? `${start.detail} Send it in a new chat from the message box.`
    : needs === 'content' ? 'There is nothing in this message to send.' : start.detail
  const [discarding, setDiscarding] = useState(false)
  const [busy, setBusy] = useState<'open' | 'retry' | 'discard' | null>(null)
  const act = async (action: 'open' | 'retry' | 'discard') => {
    setBusy(action)
    try {
      if (action === 'open') {
        if (await store.openFailedStart(start.id)) onClose()
      } else if (action === 'retry') {
        await store.retryFailedStart(start.id)
        const current = store.getSnapshot().failedStarts.find(one => one.id === start.id)
        if (current?.session && current.delivery !== 'ready') onClose()
      } else await store.discardFailedStart(start.id)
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
  const location = start.session ? 'Folder' : start.place.worktree ? 'New worktree in' : start.place.testCommit ? 'Tests a commit of' : 'Starts in'
  return <Dialog title={unconfirmed ? 'First message unconfirmed' : 'First message not sent'} size="md" onClose={onClose}
    description={unconfirmed ? 'Check the conversation before sending again.' : homeRelativeText(why, home)} scrollDescription
    footer={<>
      {needs ? <Button disabled={busy !== null} onClick={() => void act('open')}>Open in message box</Button>
        : <Button disabled={busy !== null} onClick={() => void act('retry')}>{unconfirmed ? 'Open conversation' : busy === 'retry' ? 'Retrying…' : 'Retry send'}</Button>}
      <Button variant="secondary" onClick={onClose}>Cancel</Button>
    </>}
    footerAside={<Button variant="quiet" disabled={busy !== null} onClick={() => setDiscarding(true)}>Discard message</Button>}>
    {pending && <Text as="p">{pending === 'local' ? 'A local copy is waiting to save on the desk.' : 'This message is kept only while this window is open.'}</Text>}
    {start.text && <Text as="p" role="prose" className="whitespace-pre-wrap break-words">{start.text}</Text>}
    {attachments.length > 0 && <Text as="p" className="break-words">Attached {attachments.join(', ')}</Text>}
    <Text as="p" title={folder ? shortPath(folder, home) : undefined}>{location} {folder ? placeName({ path: folder }) ?? folderName(folder) : 'Chats'}</Text>
    {discarding && <ConfirmDialog title="Discard this message?" confirmLabel="Discard message" tone="destructive"
      onCancel={() => setDiscarding(false)} onConfirm={() => { setDiscarding(false); void act('discard') }}>
      {unconfirmed ? 'If it did not arrive, its words and attachments are kept nowhere else.' : 'It was not sent. Its words and attachments are kept nowhere else.'}
    </ConfirmDialog>}
  </Dialog>
}
